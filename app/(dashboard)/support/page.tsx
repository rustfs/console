"use client"

import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import Image from "next/image"
import Link from "next/link"
import { notFound, useSearchParams } from "next/navigation"
import {
  RiArrowRightLine,
  RiExternalLinkLine,
  RiInformationLine,
  RiLayoutColumnLine,
  RiMailLine,
} from "@remixicon/react"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { CopyButton } from "@/components/copy-button"
import { ServiceCatalog, serviceSummaries } from "@/components/enterprise/catalog"
import { PlanComparison, SupportQuestions } from "@/components/enterprise/plans"
import { InquirySheet } from "@/components/enterprise/inquiry"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useEnterpriseSupport } from "@/hooks/use-enterprise-support"
import { inquiryWebsite } from "@/lib/enterprise-inquiry"
import { SERVICE_LABELS, SUPPORT_EMAIL, supportContext, type SupportService } from "@/lib/enterprise-support"
import { buildRoute } from "@/lib/routes"

const tabs = [
  ["services", "Service catalog"],
  ["plans", "Plan comparison"],
  ["faq", "FAQ"],
]

export default function SupportPage() {
  const { t } = useTranslation()
  const search = useSearchParams()
  const enabled = useEnterpriseSupport()
  const [tab, setTab] = useState("services")
  const compare = useRef<HTMLButtonElement>(null)
  const [inquiry, setInquiry] = useState<{ service?: SupportService }>()
  if (!enabled) notFound()

  const context = supportContext(search.get("source"))
  const quote = (
    <Button
      type="button"
      onClick={() => setInquiry({ service: context?.service })}
      className="h-auto max-w-full whitespace-normal max-sm:grow"
    >
      {t("Get an enterprise quote")} <RiArrowRightLine className="rtl:rotate-180" aria-hidden />
    </Button>
  )

  function comparePlans() {
    setTab("plans")
    compare.current?.focus({ preventScroll: true })
    requestAnimationFrame(() => compare.current?.scrollIntoView({ block: "start" }))
  }

  return (
    <Page>
      <PageHeader
        actions={
          <div className="flex items-center gap-1 text-sm text-link">
            <a className="inline-flex min-h-10 items-center gap-2 hover:underline" href={`mailto:${SUPPORT_EMAIL}`}>
              <RiMailLine className="size-4" aria-hidden />
              {SUPPORT_EMAIL}
            </a>
            <CopyButton iconOnly value={SUPPORT_EMAIL} label={t("Copy email address")} />
          </div>
        }
      >
        <h1>{t("Enterprise support")}</h1>
      </PageHeader>

      <section className="relative isolate flex min-w-0 items-center overflow-hidden border bg-card">
        <div
          aria-hidden
          className="absolute inset-y-0 end-0 -z-10 h-26 w-3/5 bg-primary/5 bg-[radial-gradient(var(--color-blue-200)_0.75px,transparent_0.9px)] bg-size-[12px_12px] mask-l-from-40% rtl:-scale-x-100 sm:h-auto dark:bg-primary/10 dark:bg-[radial-gradient(var(--color-blue-900)_0.75px,transparent_0.9px)]"
        />
        <Image
          src={buildRoute("/svg/enterprise-support.svg")}
          alt=""
          width={480}
          height={226}
          className="absolute end-0 top-0 -z-10 h-26 w-[44%] max-w-lg object-contain sm:end-[2%] sm:h-full"
        />
        <div className="w-full p-5 sm:w-[58%] sm:p-6 xl:p-8">
          <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-link before:w-4 before:border-t-2 before:border-brand">
            RustFS Enterprise
          </div>
          <h2 className="mb-2 min-h-12 max-w-[56%] text-lg leading-snug font-semibold text-balance wrap-anywhere sm:min-h-0 sm:max-w-none lg:text-[22px]">
            {context ? t(SERVICE_LABELS[context.service]) : t("Expert support for production clusters")}
          </h2>
          <p className="max-w-lg text-sm leading-relaxed text-balance text-muted-foreground">
            {context
              ? t(serviceSummaries[context.service])
              : t(
                  "RustFS engineers can help you design, migrate and expand your cluster. Pricing depends on your deployment and support needs.",
                )}
          </p>
          <div className="mt-5 flex flex-wrap gap-2 sm:gap-3">
            {quote}
            <Button
              type="button"
              variant="outline"
              className="h-auto max-w-full whitespace-normal max-sm:grow"
              onClick={comparePlans}
            >
              <RiLayoutColumnLine aria-hidden />
              {t("Compare plans")}
            </Button>
          </div>
        </div>
      </section>

      <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-5">
        <TabsList
          variant="line"
          aria-label={t("Enterprise support")}
          className="h-auto w-full justify-start gap-0 border-b p-0"
        >
          {tabs.map(([value, label]) => (
            <TabsTrigger
              key={value}
              value={value}
              ref={value === "plans" ? compare : undefined}
              className="h-auto min-w-0 scroll-mt-20 px-2 text-sm whitespace-normal max-sm:basis-auto after:bg-primary group-data-horizontal/tabs:after:-bottom-px data-active:text-link sm:flex-none sm:px-4 dark:data-active:text-link"
            >
              {t(label)}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="services">
          <ServiceCatalog onQuote={(service) => setInquiry({ service })} />
        </TabsContent>
        <TabsContent value="plans" className="space-y-4">
          <PlanComparison />
          <div className="flex justify-end">{quote}</div>
        </TabsContent>
        <TabsContent value="faq">
          <SupportQuestions />
        </TabsContent>
      </Tabs>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
          <span className="inline-flex items-center gap-2">
            <RiInformationLine className="size-4 shrink-0" aria-hidden />
            {t("RustFS is free to self-host. Enterprise support is optional.")}
          </span>
          <Link href="/license" className="inline-flex min-h-10 items-center gap-1 text-link hover:underline">
            {t("View open source license")}
            <RiArrowRightLine aria-hidden className="size-4 rtl:rotate-180" />
          </Link>
        </div>
        <a
          href={inquiryWebsite(context?.source)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-10 items-center gap-1 text-link hover:underline"
        >
          {t("Contact us on the RustFS website")}
          <RiExternalLinkLine className="size-4" aria-hidden />
        </a>
      </div>
      <InquirySheet
        open={!!inquiry}
        onOpenChange={(open) => {
          if (!open) setInquiry(undefined)
        }}
        initialService={inquiry?.service}
        source={context?.source}
      />
    </Page>
  )
}
