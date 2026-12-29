"use client"

import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiArrowRightLine,
  RiArrowRightSLine,
  RiCodeBoxLine,
  RiDatabase2Line,
  RiFolderTransferLine,
  RiLayoutGridLine,
  RiPulseLine,
  RiStackLine,
} from "@remixicon/react"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { SERVICE_LABELS, SUPPORT_SERVICES, type SupportService } from "@/lib/enterprise-support"

export const serviceSummaries: Record<SupportService, string> = {
  architecture: "Review cluster topology, hardware and networking.",
  migration: "Plan migration batches, verification and cutover.",
  expansion: "Review the new topology and verify your expansion.",
  operations: "Check cluster health and troubleshoot incidents.",
  capacity: "Estimate usable capacity and future storage needs.",
  integration: "Assess compatibility and integrate your applications.",
}

const services = {
  architecture: {
    icon: RiLayoutGridLine,
    steps: [
      "Discuss workload patterns and availability requirements.",
      "Review node placement, network bandwidth and failure domains.",
      "Identify configuration changes before launch.",
    ],
  },
  migration: {
    icon: RiFolderTransferLine,
    steps: [
      "Check source compatibility and data volume.",
      "Plan backfill and the cutover window.",
      "Verify migrated objects and rehearse rollback.",
    ],
  },
  expansion: {
    icon: RiStackLine,
    steps: [
      "Review the current pool layout and erasure coding settings.",
      "Check new nodes, drive layout and usable capacity.",
      "Plan the maintenance window and post-expansion checks.",
    ],
  },
  operations: {
    icon: RiPulseLine,
    steps: [
      "Review disk health and capacity trends.",
      "Investigate anomalies using monitoring data.",
      "Agree on follow-up actions and a review schedule.",
    ],
  },
  capacity: {
    icon: RiDatabase2Line,
    steps: [
      "Estimate growth and retention periods.",
      "Account for redundancy and peak traffic.",
      "Plan storage purchases in stages.",
    ],
  },
  integration: {
    icon: RiCodeBoxLine,
    steps: [
      "Map application workflows and SDK requirements.",
      "Check API compatibility and required changes.",
      "Define deliverables, milestones and acceptance criteria.",
    ],
  },
}

export function ServiceCatalog({ onQuote }: { onQuote: (service: SupportService) => void }) {
  const { t } = useTranslation()
  const [active, setActive] = useState<SupportService>()
  return (
    <Sheet
      open={!!active}
      onOpenChange={(open) => {
        if (!open) setActive(undefined)
      }}
    >
      <div className="grid gap-px border bg-border md:grid-cols-2">
        {SUPPORT_SERVICES.map((service) => {
          const Icon = services[service].icon
          return (
            <button
              key={service}
              type="button"
              aria-haspopup="dialog"
              onClick={() => setActive(service)}
              className="group flex min-h-22 items-center gap-3 bg-card p-4 text-start hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:min-h-27 lg:gap-4 lg:p-6"
            >
              <span className="grid size-10 shrink-0 place-items-center bg-selection/50 text-link">
                <Icon className="size-5" aria-hidden />
              </span>
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-sm font-semibold group-hover:text-link lg:text-[15px]">
                  {t(SERVICE_LABELS[service])}
                </span>
                <span className="mt-1 block text-[13px] leading-relaxed text-muted-foreground">
                  {t(serviceSummaries[service])}
                </span>
              </span>
              <RiArrowRightSLine
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground group-hover:text-link rtl:rotate-180"
              />
            </button>
          )
        })}
      </div>
      {active && (
        <SheetContent className="max-h-dvh gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
          <SheetHeader className="shrink-0 gap-1 border-b px-4 py-5 pe-14 sm:ps-6">
            <SheetTitle className="text-xl font-semibold">{t(SERVICE_LABELS[active])}</SheetTitle>
            <SheetDescription className="text-sm">{t(serviceSummaries[active])}</SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto p-4 sm:p-6">
            <ol className="space-y-6 text-sm">
              {services[active].steps.map((step, index) => (
                <li key={step} className="flex items-start gap-3">
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center bg-selection/50 font-mono text-link"
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <span className="py-1">{t(step)}</span>
                </li>
              ))}
            </ol>
            <p className="mt-6 bg-muted p-4 text-sm text-muted-foreground">
              {t("Scope and pricing are agreed with the RustFS team.")}
            </p>
          </div>
          <SheetFooter className="flex-row flex-wrap justify-end border-t sm:px-6">
            <SheetClose render={<Button variant="outline" />}>{t("Back")}</SheetClose>
            <Button
              onClick={() => {
                setActive(undefined)
                onQuote(active)
              }}
            >
              {t("Get an enterprise quote")}
              <RiArrowRightLine aria-hidden className="rtl:rotate-180" />
            </Button>
          </SheetFooter>
        </SheetContent>
      )}
    </Sheet>
  )
}
