"use client"

import type { RefObject } from "react"
import { useTranslation } from "react-i18next"
import {
  RiArrowRightLine,
  RiArrowRightSLine,
  RiArrowUpCircleLine,
  RiDatabase2Line,
  RiFolderTransferLine,
  RiLayoutGridLine,
  RiPulseLine,
  RiRocket2Line,
  RiShieldCheckLine,
  RiStackLine,
} from "@remixicon/react"
import { SupportContact } from "./contact"
import { Button } from "@/components/ui/button"
import { DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { cn } from "@/lib/utils"
import { SERVICE_LABELS, SUPPORT_SERVICES, type SupportService } from "@/lib/enterprise-support"

const services = {
  architecture: {
    summary: "Review cluster topology, hardware and networking.",
    icon: RiLayoutGridLine,
    steps: [
      "Discuss workload patterns and availability requirements.",
      "Review node placement, network bandwidth and failure domains.",
      "Identify configuration changes before launch.",
    ],
  },
  migration: {
    summary: "Plan migration batches, verification and cutover.",
    icon: RiFolderTransferLine,
    steps: [
      "Check source compatibility and data volume.",
      "Plan backfill and the cutover window.",
      "Verify migrated objects and rehearse rollback.",
    ],
  },
  expansion: {
    summary: "Review the new topology and verify your expansion.",
    icon: RiStackLine,
    steps: [
      "Review the current pool layout and erasure coding settings.",
      "Check new nodes, drive layout and usable capacity.",
      "Plan the maintenance window and post-expansion checks.",
    ],
  },
  operations: {
    summary: "Check cluster health and troubleshoot incidents.",
    icon: RiPulseLine,
    steps: [
      "Review disk health and capacity trends.",
      "Investigate anomalies using monitoring data.",
      "Agree on follow-up actions and a review schedule.",
    ],
  },
  capacity: {
    summary: "Estimate usable capacity and future storage needs.",
    icon: RiDatabase2Line,
    steps: [
      "Estimate growth and retention periods.",
      "Account for redundancy and peak traffic.",
      "Plan storage purchases in stages.",
    ],
  },
  disasterRecovery: {
    summary: "Plan for service continuity across data centers or regions.",
    icon: RiShieldCheckLine,
    steps: [
      "Define recovery time and data loss targets for critical workloads.",
      "Plan site replication, bucket replication and backups.",
      "Rehearse failover, recovery and failback.",
    ],
  },
  deployment: {
    summary: "Prepare your environment and verify your deployment.",
    icon: RiRocket2Line,
    steps: [
      "Check hosts, disk mounts and network connectivity.",
      "Review deployment settings and startup steps.",
      "Verify node health and basic read and write operations.",
    ],
  },
  upgrade: {
    summary: "Plan and verify RustFS upgrades to reduce disruption.",
    icon: RiArrowUpCircleLine,
    steps: [
      "Check cluster health, version compatibility and configuration changes.",
      "Plan the upgrade path, maintenance window and contingency steps.",
      "Assist with the upgrade and verify data integrity, cluster health and applications.",
    ],
  },
}

export function ServiceCatalog({
  current,
  onSelect,
}: {
  current?: SupportService
  onSelect: (service: SupportService, trigger: HTMLButtonElement) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="mt-2 grid grid-cols-2 gap-x-3 sm:gap-x-5 xl:gap-x-7">
      {SUPPORT_SERVICES.map((service) => {
        const Icon = services[service].icon
        return (
          <button
            key={service}
            type="button"
            aria-haspopup="dialog"
            aria-current={current === service || undefined}
            onClick={(event) => onSelect(service, event.currentTarget)}
            className={cn(
              "group flex min-h-11 min-w-0 items-center gap-1.5 py-2 text-start text-[13px] font-medium wrap-anywhere hover:bg-selection/40 hover:text-link focus-visible:outline-2 focus-visible:outline-ring nth-[n+3]:border-t sm:gap-2.5 sm:text-sm",
              current === service && "bg-selection/50 font-semibold text-link underline underline-offset-4",
            )}
          >
            <Icon className="size-4 shrink-0 text-link sm:size-4.5" aria-hidden />
            <span className="min-w-0 flex-1">{t(SERVICE_LABELS[service])}</span>
            <RiArrowRightSLine
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground group-hover:text-link max-[370px]:hidden rtl:rotate-180"
            />
          </button>
        )
      })}
    </div>
  )
}

export function ServiceDetails({
  service,
  title,
  onCancel,
  onContinue,
}: {
  service: SupportService
  title: RefObject<HTMLHeadingElement | null>
  onCancel: () => void
  onContinue: () => void
}) {
  const { t } = useTranslation()
  const { icon: Icon, summary, steps } = services[service]
  return (
    <>
      <DialogHeader className="md:ps-8">
        <DialogTitle ref={title} tabIndex={-1}>
          {t(SERVICE_LABELS[service])}
        </DialogTitle>
        <DialogDescription>{t("Enterprise Support")}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-5 text-sm md:px-8 md:text-base">
        <div className="flex items-center gap-3 font-semibold">
          <span className="grid size-10 shrink-0 place-items-center bg-selection/50 text-link">
            <Icon aria-hidden className="size-5" />
          </span>
          {t(summary)}
        </div>
        <h3 className="border-t pt-5 text-[15px] font-semibold md:text-base">{t("How the RustFS team can help")}</h3>
        <ol className="space-y-5">
          {steps.map((step, index) => (
            <li key={step} className="flex items-start gap-3">
              <span aria-hidden className="grid size-8 shrink-0 place-items-center bg-selection/50 font-mono text-link">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span className="py-1 text-muted-foreground">{t(step)}</span>
            </li>
          ))}
        </ol>
        <p className="bg-muted p-4 text-[13px] text-muted-foreground">
          {t("Scope and pricing are agreed with the RustFS team.")}
        </p>
        <SupportContact />
      </DialogBody>
      <DialogFooter className="flex-row flex-wrap justify-end md:px-8">
        <Button variant="outline" onClick={onCancel}>
          {t("Back")}
        </Button>
        <Button onClick={onContinue} className="h-auto! max-w-full whitespace-normal wrap-anywhere">
          {t("Get Enterprise Support")}
          <RiArrowRightLine aria-hidden className="rtl:rotate-180" />
        </Button>
      </DialogFooter>
    </>
  )
}
