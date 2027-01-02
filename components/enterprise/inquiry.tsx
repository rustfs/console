"use client"

import { useId, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowRightLine, RiExternalLinkLine, RiFileCopyLine, RiMailLine, RiShieldCheckLine } from "@remixicon/react"
import { SupportContact } from "./contact"
import { DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Button, buttonVariants } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Textarea } from "@/components/ui/textarea"
import { copyToClipboard } from "@/lib/clipboard"
import {
  inquiryMailto,
  inquiryText,
  inquiryWebsite,
  newInquiry,
  STORAGE_SIZES,
  validateInquiry,
} from "@/lib/enterprise-inquiry"
import { SERVICE_LABELS, SUPPORT_SERVICES, type SupportService, type SupportSource } from "@/lib/enterprise-support"
import { useMessage } from "@/lib/feedback/message"

interface InquiryFormProps {
  initialService?: SupportService
  source?: SupportSource
  title: RefObject<HTMLHeadingElement | null>
  onCancel: () => void
}

const footerClass =
  "flex-row flex-wrap justify-end px-4 py-3 sm:px-6 sm:py-4 md:px-8 [@media(max-height:540px)]:py-2.5 [&>*]:h-auto! [&>*]:max-w-full [&>*]:py-2 [&>*]:whitespace-normal [&>*]:wrap-anywhere"

export function InquiryForm({ initialService, source, title, onCancel }: InquiryFormProps) {
  const { t } = useTranslation()
  const id = useId()
  const [draft, setDraft] = useState(() => newInquiry(initialService))
  const [attempted, setAttempted] = useState(false)
  const [review, setReview] = useState(false)
  const errors = attempted ? validateInquiry(draft) : {}

  useLayoutEffect(() => {
    title.current?.focus()
  }, [review, title])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttempted(true)
    const invalid = validateInquiry(draft)
    if (invalid.services || invalid.company || invalid.email) {
      const selector = invalid.services ? '[role="checkbox"]' : invalid.company ? '[name="company"]' : '[name="email"]'
      const target = event.currentTarget.querySelector<HTMLElement>(selector)
      requestAnimationFrame(() => target?.focus())
      return
    }
    setReview(true)
  }

  return (
    <>
      <DialogHeader className="gap-1.5 py-3 ps-4 sm:py-5 sm:ps-6 md:ps-8 [@media(max-height:540px)]:py-2.5">
        <DialogTitle ref={title} tabIndex={-1}>
          {review ? t("Review inquiry") : t("Get Enterprise Support")}
        </DialogTitle>
        <DialogDescription>
          {review
            ? t("Open a draft in your email app or copy the text below. You decide when to send it.")
            : t("Prepare your inquiry locally. Nothing is sent automatically.")}
        </DialogDescription>
      </DialogHeader>
      {review ? (
        <InquiryPreview text={inquiryText(draft, t)} source={source} onEdit={() => setReview(false)} />
      ) : (
        <>
          <DialogBody className="px-4 py-3 text-sm sm:p-6 md:px-8">
            <form id={id} noValidate onSubmit={submit}>
              <FieldGroup className="gap-3 sm:gap-5">
                <FieldSet
                  className="min-w-0 gap-1"
                  aria-describedby={errors.services ? id + "-services-error" : undefined}
                >
                  <FieldLegend>
                    {t("Services")} <span className="text-destructive">*</span>{" "}
                    <span className="text-xs font-normal text-muted-foreground">{t("Select all that apply")}</span>
                  </FieldLegend>
                  <div className="grid grid-cols-2 gap-x-2 sm:gap-x-4 sm:gap-y-1 min-[43.5rem]:[&:lang(zh)]:grid-cols-4">
                    {SUPPORT_SERVICES.map((service) => (
                      <FieldLabel
                        key={service}
                        className="min-h-11 min-w-0 cursor-pointer text-sm font-normal wrap-anywhere sm:min-h-9"
                      >
                        <Checkbox
                          name="services"
                          value={service}
                          checked={draft.services.includes(service)}
                          aria-invalid={!!errors.services}
                          aria-describedby={errors.services ? id + "-services-error" : undefined}
                          onCheckedChange={(checked) =>
                            setDraft((prev) => ({
                              ...prev,
                              services: checked
                                ? [...prev.services, service]
                                : prev.services.filter((item) => item !== service),
                            }))
                          }
                        />
                        {t(SERVICE_LABELS[service])}
                      </FieldLabel>
                    ))}
                  </div>
                  <FieldError id={id + "-services-error"}>{errors.services && t(errors.services)}</FieldError>
                </FieldSet>
                <Field>
                  <FieldLabel className="text-sm" htmlFor={id + "-capacity"}>
                    {t("Estimated storage capacity")}
                  </FieldLabel>
                  <NativeSelect
                    id={id + "-capacity"}
                    name="capacity"
                    value={draft.capacity}
                    onChange={(e) => setDraft({ ...draft, capacity: e.target.value })}
                    className="w-full"
                  >
                    {STORAGE_SIZES.map((size) => (
                      <NativeSelectOption key={size} value={size}>
                        {t(size)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <div className="grid min-w-0 gap-3 min-[35rem]:grid-cols-2 sm:gap-5">
                  {(["company", "email"] as const).map((field) => (
                    <Field key={field} className="min-w-0">
                      <FieldLabel className="text-sm" htmlFor={id + field}>
                        {field === "email" ? t("Work email") : t("Company name")}{" "}
                        <span className="text-destructive">*</span>
                      </FieldLabel>
                      <Input
                        id={id + field}
                        name={field}
                        type={field === "email" ? "email" : "text"}
                        dir={field === "email" ? "ltr" : "auto"}
                        placeholder={field === "email" ? "name@example.com" : t("Enter your company name")}
                        required
                        maxLength={160}
                        autoComplete={field === "email" ? "email" : "organization"}
                        aria-invalid={!!errors[field]}
                        aria-describedby={errors[field] ? id + field + "-error" : undefined}
                        value={draft[field]}
                        onChange={(e) => setDraft({ ...draft, [field]: e.target.value })}
                      />
                      <FieldError id={id + field + "-error"}>{errors[field] && t(errors[field])}</FieldError>
                    </Field>
                  ))}
                </div>
                <Field>
                  <FieldLabel className="text-sm" htmlFor={id + "-details"}>
                    {t("Project details (optional)")}
                  </FieldLabel>
                  <FieldDescription id={id + "-privacy"} className="flex gap-2">
                    <RiShieldCheckLine className="size-4 shrink-0" aria-hidden />
                    {t("Do not include credentials, internal addresses, or raw logs.")}
                  </FieldDescription>
                  <Textarea
                    className="min-h-21 text-base md:text-sm md:[@media(min-height:50rem)]:min-h-28"
                    id={id + "-details"}
                    name="details"
                    spellCheck={false}
                    maxLength={1000}
                    rows={3}
                    value={draft.details}
                    onChange={(e) => setDraft({ ...draft, details: e.target.value })}
                    placeholder={t("Describe your goals, timeline, or the help you need.")}
                    aria-describedby={id + "-privacy"}
                  />
                </Field>
              </FieldGroup>
            </form>
          </DialogBody>
          <DialogFooter className={footerClass}>
            <Button type="button" variant="outline" onClick={onCancel}>
              {t("Cancel")}
            </Button>
            <Button type="submit" form={id}>
              {t("Review inquiry")}
              <RiArrowRightLine className="rtl:rotate-180" aria-hidden />
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  )
}

function InquiryPreview({ text, source, onEdit }: { text: string; source?: SupportSource; onEdit: () => void }) {
  const { t } = useTranslation()
  const message = useMessage()
  const preview = useRef<HTMLTextAreaElement>(null)
  const [manual, setManual] = useState(false)
  const mailto = inquiryMailto(text)
  async function copy() {
    try {
      await copyToClipboard(text)
      setManual(false)
      message.success(t("Copy Success"))
    } catch {
      setManual(true)
      preview.current?.focus()
      preview.current?.select()
    }
  }
  return (
    <>
      <DialogBody className="space-y-4 p-4 text-sm sm:space-y-5 sm:p-6 md:px-8">
        <SupportContact showEmailLink={false} />
        <Textarea
          className="min-h-56 resize-none bg-muted text-base md:min-h-64 md:text-sm md:leading-relaxed"
          readOnly
          spellCheck={false}
          ref={preview}
          value={text}
          aria-label={t("Inquiry text")}
        />
        {manual && <FieldError>{t("Automatic copy failed. Select and copy the inquiry text manually.")}</FieldError>}
        {!mailto && (
          <p role="status">
            {t("This draft is too long for an email link. Copy the full text into your email app instead.")}
          </p>
        )}
        <div className="border-t pt-4">
          <a
            href={inquiryWebsite(source)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 font-medium text-link hover:underline"
          >
            {t("Contact us on the RustFS website")}
            <RiExternalLinkLine className="size-4" aria-hidden />
          </a>
          <p className="text-xs text-muted-foreground">{t("The website opens in a new tab without your form data.")}</p>
        </div>
      </DialogBody>
      <DialogFooter className={`${footerClass} max-sm:grid max-sm:grid-cols-2`}>
        <Button className="sm:me-auto" type="button" variant="ghost" onClick={onEdit}>
          {t("Edit")}
        </Button>
        <Button type="button" onClick={copy} variant={mailto ? "outline" : "default"}>
          <RiFileCopyLine aria-hidden />
          {t("Copy inquiry")}
        </Button>
        {mailto && (
          <a className={buttonVariants({ className: "max-sm:col-span-full" })} href={mailto}>
            <RiMailLine aria-hidden />
            {t("Open email app")}
          </a>
        )}
      </DialogFooter>
    </>
  )
}
