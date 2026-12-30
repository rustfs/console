"use client"

import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import Image from "next/image"
import Link from "next/link"
import { notFound, useSearchParams } from "next/navigation"
import {
  RiArrowLeftLine,
  RiArrowRightLine,
  RiBookOpenLine,
  RiExternalLinkLine,
  RiMailLine,
  RiSlackLine,
  RiTeamLine,
  RiTicket2Line,
  RiVideoOnLine,
} from "@remixicon/react"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { ServiceCatalog, ServiceDetails } from "@/components/enterprise/catalog"
import { SupportContact } from "@/components/enterprise/contact"
import { InquiryForm } from "@/components/enterprise/inquiry"
import { Dialog, DialogContent } from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { useEnterpriseSupport } from "@/hooks/use-enterprise-support"
import { supportContext, type SupportService } from "@/lib/enterprise-support"
import { buildRoute } from "@/lib/routes"

const channels = [
  ["Ticketing system", RiTicket2Line],
  ["Dedicated Slack channel", RiSlackLine],
  ["Email support", RiMailLine],
  ["Online meetings", RiVideoOnLine],
  ["Dedicated support team", RiTeamLine],
] as const

const panelClass =
  "grid min-w-0 grid-rows-[auto_1fr] border bg-card @min-[42rem]/help:row-span-2 @min-[42rem]/help:grid-rows-subgrid @min-[42rem]/help:gap-y-0"
const communitySlackUrl = "https://join.slack.com/t/rustfs-community/shared_invite/zt-4m8x639ra-Kwby7yhTHnKI9XDqVkokdA"

function SupportHeader({
  id,
  title,
  description,
}: {
  id: "community" | "enterprise"
  title: string
  description: string
}) {
  return (
    <header className="relative isolate flex min-h-24 items-center overflow-hidden border-b p-4 sm:p-5 xl:min-h-32 xl:p-7">
      <div
        aria-hidden
        className="absolute inset-y-0 end-0 -z-10 w-2/3 bg-primary/5 bg-[radial-gradient(var(--color-blue-200)_0.75px,transparent_0.9px)] bg-size-[12px_12px] mask-l-from-25% rtl:-scale-x-100 dark:bg-primary/10 dark:bg-[radial-gradient(var(--color-blue-900)_0.75px,transparent_0.9px)]"
      />
      <Image
        src={buildRoute(`/svg/${id}-support.svg`)}
        alt=""
        width={480}
        height={226}
        className="absolute end-0 top-0 -z-10 h-full w-[40%] max-w-70 object-contain"
      />
      <div className="w-[65%] wrap-anywhere">
        <h2 id={id} className="text-lg leading-snug font-semibold xl:text-[22px]">
          {title}
        </h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-balance text-muted-foreground">{description}</p>
      </div>
    </header>
  )
}

function CommunityLink({ href, label = href }: { href: string; label?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-11 max-w-full items-center gap-2 font-medium text-link hover:underline sm:min-h-8"
    >
      <bdi>{label}</bdi>
      <RiExternalLinkLine className="size-4 shrink-0" aria-hidden />
    </a>
  )
}

function CommunitySupport() {
  const { t } = useTranslation()
  return (
    <section className={panelClass} aria-labelledby="community">
      <SupportHeader
        id="community"
        title={t("Community Support")}
        description={t("Ask the community or browse the documentation.")}
      />
      <div className="grid divide-y px-4 text-sm wrap-anywhere sm:px-5 xl:px-7">
        <div className="flex flex-col items-start justify-center gap-2 py-5 sm:gap-3 sm:py-7">
          <h3 className="flex items-center gap-2.5 text-base font-semibold">
            <RiSlackLine className="size-6 shrink-0 text-link" aria-hidden />
            {t("Slack Channel")}
          </h3>
          <p className="leading-relaxed text-muted-foreground">
            {t("Community members volunteer their time. A quick resolution is not guaranteed.")}
          </p>
          <CommunityLink href={communitySlackUrl} label={t("Join Slack channel")} />
        </div>
        <div className="flex flex-col items-start justify-center gap-2 py-5 sm:gap-3 sm:py-7">
          <h3 className="flex items-center gap-2.5 text-base font-semibold">
            <RiBookOpenLine className="size-6 shrink-0 text-link" aria-hidden />
            {t("RustFS documentation")}
          </h3>
          <p className="leading-relaxed text-muted-foreground">
            {t("Find guides for installing, configuring and operating RustFS.")}
          </p>
          <CommunityLink href="https://docs.rustfs.com" />
        </div>
      </div>
    </section>
  )
}

type SupportStep = { name: "detail"; service: SupportService } | { name: "inquiry"; service?: SupportService }

function EnterpriseSupport({ context }: { context: ReturnType<typeof supportContext> }) {
  const { t } = useTranslation()
  const [step, setStep] = useState<SupportStep>()
  const trigger = useRef<HTMLButtonElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  function open(next: SupportStep, button: HTMLButtonElement) {
    trigger.current = button
    setStep(next)
  }
  return (
    <section className={panelClass} aria-labelledby="enterprise">
      <SupportHeader id="enterprise" title={t("Enterprise Support")} description={t("Support from the RustFS team.")} />
      <div className="@container flex min-w-0 flex-col">
        <div className="flex-1 space-y-5 p-4 sm:p-5 xl:px-7 xl:py-6">
          <div>
            <h3 className="text-[15px] font-semibold">{t("Service scope")}</h3>
            <ServiceCatalog
              current={context?.service}
              onSelect={(service, button) => open({ name: "detail", service }, button)}
            />
          </div>
          <div>
            <h3 className="text-[15px] font-semibold">{t("Support channels")}</h3>
            <ul className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3.5 text-[13px] @min-[32rem]:grid-cols-[1fr_1.3fr_1fr] @min-[26rem]:text-sm">
              {channels.map(([channel, Icon]) => (
                <li key={channel} className="flex min-w-0 items-center gap-1.5 wrap-anywhere @min-[26rem]:gap-2.5">
                  <Icon className="size-4 shrink-0 text-link @min-[26rem]:size-4.5" aria-hidden />
                  {t(channel)}
                </li>
              ))}
            </ul>
          </div>
        </div>
        <footer className="flex flex-col-reverse items-center justify-between gap-2 border-t p-4 @min-[26rem]:flex-row @min-[26rem]:flex-wrap sm:px-5 xl:px-7">
          <SupportContact />
          <Button
            type="button"
            aria-haspopup="dialog"
            className="h-auto w-full max-w-full whitespace-normal wrap-anywhere @min-[26rem]:w-auto"
            onClick={(event) => open({ name: "inquiry", service: context?.service }, event.currentTarget)}
          >
            {t("Get Enterprise Support")} <RiArrowRightLine className="rtl:rotate-180" aria-hidden />
          </Button>
        </footer>
      </div>

      <Dialog
        open={!!step}
        onOpenChange={(open) => {
          if (!open) setStep(undefined)
        }}
      >
        <DialogContent
          initialFocus={title}
          finalFocus={trigger}
          className="w-[calc(100%-2rem)] grid-cols-[minmax(0,1fr)] wrap-anywhere sm:max-w-[50rem]"
        >
          {step?.name === "detail" && (
            <ServiceDetails
              service={step.service}
              title={title}
              onCancel={() => setStep(undefined)}
              onContinue={() => setStep({ name: "inquiry", service: step.service })}
            />
          )}
          {step?.name === "inquiry" && (
            <InquiryForm
              title={title}
              initialService={step.service}
              source={context?.source}
              onCancel={() => setStep(undefined)}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  )
}

export default function SupportPage() {
  const { t } = useTranslation()
  const search = useSearchParams()
  const enabled = useEnterpriseSupport()
  if (!enabled) notFound()
  const context = supportContext(search.get("source"))
  return (
    <Page className="@container/help">
      <PageHeader
        actions={
          context && (
            <Link
              href={context.href}
              onNavigate={(event) => {
                // Preserve the selected bucket without putting its name in the help URL.
                const nav = window.navigation
                if (!nav?.currentEntry) return
                const previous = nav.entries()[nav.currentEntry.index - 1]
                if (!previous?.sameDocument || !previous.url) return
                const url = new URL(previous.url)
                if (
                  url.origin === window.location.origin &&
                  url.pathname.replace(/\/$/, "") === buildRoute(context.href)
                ) {
                  event.preventDefault()
                  window.history.back()
                }
              }}
              className="inline-flex min-h-10 items-center gap-2 text-sm font-medium text-link hover:underline"
            >
              <RiArrowLeftLine className="size-4 rtl:rotate-180" aria-hidden />
              {t("Back")} · {t(context.label)}
            </Link>
          )
        }
      >
        <h1>{t("Get Help")}</h1>
      </PageHeader>
      <div className="grid gap-4 @min-[42rem]/help:grid-cols-[minmax(0,42fr)_minmax(0,58fr)] @min-[42rem]/help:gap-y-0 xl:gap-x-5">
        <CommunitySupport />
        <EnterpriseSupport key={context?.source} context={context} />
      </div>
    </Page>
  )
}
