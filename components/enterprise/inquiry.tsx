"use client"

import { useId, useRef, useState, type FormEvent } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowRightLine, RiExternalLinkLine, RiFileCopyLine, RiMailLine, RiShieldCheckLine } from "@remixicon/react"
import { CopyButton } from "@/components/copy-button"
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
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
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
import {
  SERVICE_LABELS,
  SUPPORT_EMAIL,
  SUPPORT_SERVICES,
  type SupportService,
  type SupportSource,
} from "@/lib/enterprise-support"
import { useMessage } from "@/lib/feedback/message"

interface InquirySheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialService?: SupportService
  source?: SupportSource
}

export function InquirySheet({ open, onOpenChange, initialService, source }: InquirySheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="max-h-dvh data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
        {open && <InquiryForm key={`${source}-${initialService}`} initialService={initialService} source={source} />}
      </SheetContent>
    </Sheet>
  )
}

function InquiryForm({ initialService, source }: Pick<InquirySheetProps, "initialService" | "source">) {
  const { t } = useTranslation()
  const id = useId()
  const title = useRef<HTMLHeadingElement>(null)
  const [draft, setDraft] = useState(() => newInquiry(initialService))
  const [attempted, setAttempted] = useState(false)
  const [review, setReview] = useState(false)
  const errors = attempted ? validateInquiry(draft) : {}

  function changeStep(preview: boolean) {
    setReview(preview)
    requestAnimationFrame(() => title.current?.focus())
  }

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
    changeStep(true)
  }

  return (
    <>
      <SheetHeader className="shrink-0 gap-1 border-b px-4 py-5 pe-14 sm:ps-6">
        <SheetTitle ref={title} tabIndex={-1} className="text-xl font-semibold">
          {review ? t("Review inquiry") : t("Get an enterprise quote")}
        </SheetTitle>
        <SheetDescription className="text-sm">
          {review
            ? t("Open a draft in your email app or copy the text below. You decide when to send it.")
            : t("Prepare your inquiry locally. Nothing is sent automatically.")}
        </SheetDescription>
      </SheetHeader>
      {review ? (
        <InquiryPreview text={inquiryText(draft, t)} source={source} onEdit={() => changeStep(false)} />
      ) : (
        <>
          <form id={id} noValidate onSubmit={submit} className="min-h-0 flex-1 overflow-y-auto p-4 text-sm sm:p-6">
            <FieldGroup>
              <FieldSet
                className="min-w-0 gap-1"
                aria-describedby={errors.services ? id + "-services-error" : undefined}
              >
                <FieldLegend>
                  {t("Services")} <span className="text-destructive">*</span>{" "}
                  <span className="text-xs font-normal text-muted-foreground">{t("Select all that apply")}</span>
                </FieldLegend>
                <div className="grid grid-cols-2 gap-x-4">
                  {SUPPORT_SERVICES.map((service) => (
                    <FieldLabel
                      key={service}
                      className="min-h-11 min-w-0 cursor-pointer text-sm wrap-anywhere sm:min-h-9"
                    >
                      <Checkbox
                        name="services"
                        aria-label={t(SERVICE_LABELS[service])}
                        value={service}
                        checked={draft.services.includes(service)}
                        aria-invalid={!!errors.services}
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
              {(["company", "email"] as const).map((field) => (
                <Field key={field}>
                  <FieldLabel className="text-sm" htmlFor={id + field}>
                    {field === "email" ? t("Work email") : t("Company name")}{" "}
                    <span className="text-destructive">*</span>
                  </FieldLabel>
                  <Input
                    id={id + field}
                    name={field}
                    type={field === "email" ? "email" : "text"}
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
              <Field>
                <FieldLabel className="text-sm" htmlFor={id + "-details"}>
                  {t("Project details (optional)")}
                </FieldLabel>
                <Textarea
                  className="min-h-24 text-base sm:text-sm"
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
                <FieldDescription id={id + "-privacy"} className="flex gap-2">
                  <RiShieldCheckLine className="size-4 shrink-0" aria-hidden />
                  {t("Do not include credentials, internal addresses, or raw logs.")}
                </FieldDescription>
              </Field>
            </FieldGroup>
          </form>
          <SheetFooter className="shrink-0 flex-row flex-wrap justify-end border-t sm:px-6">
            <SheetClose render={<Button type="button" variant="outline" />}>{t("Cancel")}</SheetClose>
            <Button type="submit" form={id}>
              {t("Review inquiry")}
              <RiArrowRightLine className="rtl:rotate-180" aria-hidden />
            </Button>
          </SheetFooter>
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
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 text-sm sm:p-6">
        <div className="flex items-center gap-2">
          <RiMailLine className="size-4" aria-hidden />
          <bdi>{SUPPORT_EMAIL}</bdi>
          <CopyButton value={SUPPORT_EMAIL} label={t("Copy email address")} iconOnly />
        </div>
        <Textarea
          className="min-h-56 resize-none bg-muted text-base sm:text-sm"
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
      </div>
      <SheetFooter className="shrink-0 flex-row flex-wrap items-center justify-end border-t max-sm:grid max-sm:grid-cols-2 sm:px-6">
        <Button className="sm:me-auto" type="button" variant="ghost" onClick={onEdit}>
          {t("Edit")}
        </Button>
        <Button
          type="button"
          className="h-auto whitespace-normal"
          onClick={copy}
          variant={mailto ? "outline" : "default"}
        >
          <RiFileCopyLine aria-hidden />
          {t("Copy inquiry")}
        </Button>
        {mailto && (
          <a className={buttonVariants({ className: "max-sm:col-span-full" })} href={mailto}>
            <RiMailLine aria-hidden />
            {t("Open email app")}
          </a>
        )}
      </SheetFooter>
    </>
  )
}
