"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useTranslation } from "react-i18next"
import {
  RiArrowRightLine,
  RiArrowUpSLine,
  RiCloseLine,
  RiCustomerService2Line,
  RiQuestionLine,
  RiArrowRightSLine,
} from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { useSidebar } from "@/components/ui/sidebar"
import { useEnterpriseSupport } from "@/hooks/use-enterprise-support"
import { useLocalStorage } from "@/hooks/use-local-storage"
import type { SupportSource } from "@/lib/enterprise-support"
import { cn } from "@/lib/utils"

export function EnterpriseSupportLink() {
  const { t } = useTranslation()
  const { state, isMobile, setOpenMobile } = useSidebar()
  const pathname = usePathname()
  const enabled = useEnterpriseSupport()
  const [compact, setCompact] = useLocalStorage("enterprise-support-compact", false)
  if (!enabled) return null

  const iconOnly = state === "collapsed" && !isMobile
  const active = pathname === "/support" || pathname === "/support/"
  const toggleLabel = compact ? t("Expand help card") : t("Collapse help card")

  return (
    <div className={cn("relative bg-selection/50 hover:bg-selection", active && "bg-selection text-link")}>
      <Link
        href="/support"
        aria-current={active ? "page" : undefined}
        aria-label={t("Get Help")}
        title={t("Get Help")}
        onNavigate={() => setOpenMobile(false)}
        className={cn(
          "block wrap-anywhere focus-visible:outline-2 focus-visible:outline-ring",
          iconOnly ? "grid size-8 place-items-center" : "p-3",
        )}
      >
        <span
          className={cn("flex items-center gap-2 text-[13px] font-semibold", !iconOnly && !active && "pe-8 sm:pe-5")}
        >
          <RiQuestionLine className="size-4 shrink-0 text-link" aria-hidden />
          {!iconOnly && t("Get Help")}
          {!iconOnly && active && <RiArrowRightSLine aria-hidden className="ms-auto size-4 rtl:rotate-180" />}
        </span>
        {!iconOnly && !compact && !active && (
          <>
            <span className="mt-1.5 block text-xs text-muted-foreground">
              {t("View community and enterprise support options.")}
            </span>
            <span className="mt-2 flex items-center gap-1.5 text-xs font-medium text-link">
              {t("View help")}
              <RiArrowRightLine className="size-3.5 shrink-0 rtl:rotate-180" aria-hidden />
            </span>
          </>
        )}
      </Link>
      {!iconOnly && !active && (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          className="absolute end-0 top-0 text-muted-foreground"
          title={toggleLabel}
          aria-label={toggleLabel}
          aria-expanded={!compact}
          onClick={() => setCompact(!compact)}
        >
          {compact ? <RiArrowUpSLine aria-hidden /> : <RiCloseLine aria-hidden />}
        </Button>
      )}
    </div>
  )
}

const prompts: Record<SupportSource, { title: string; description: string; action: string }> = {
  expand: {
    title: "Need help expanding your cluster?",
    description: "Review your topology, capacity and expansion plan with a RustFS engineer.",
    action: "Get expansion help",
  },
  migration: {
    title: "Moving data from another storage system?",
    description: "Plan migration batches, data verification and cutover with the RustFS team.",
    action: "Get a migration plan",
  },
  status: {
    title: "Need regular cluster health checks?",
    description: "Have a RustFS engineer review capacity trends, performance and potential issues.",
    action: "Explore health checks",
  },
  site: {
    title: "Planning disaster recovery across regions?",
    description: "Review site placement, replication and recovery objectives with the RustFS team.",
    action: "Plan disaster recovery",
  },
  buckets: {
    title: "Planning your storage capacity?",
    description: "Estimate future storage needs based on growth and retention periods.",
    action: "Get capacity planning help",
  },
}

export function EnterpriseSupportPrompt({ source }: { source: SupportSource }) {
  const { t } = useTranslation()
  const enabled = useEnterpriseSupport()
  const [dismissed, setDismissed] = useLocalStorage(`enterprise-support-${source}-dismissed`, false)
  if (!enabled || dismissed) return null

  const prompt = prompts[source]
  return (
    <aside
      aria-label={t("Enterprise Support")}
      className="relative flex flex-wrap items-center gap-x-3.5 border-s-2 border-brand bg-selection/50 p-4 pe-12 wrap-anywhere sm:ps-5"
    >
      <RiCustomerService2Line className="hidden size-5 shrink-0 text-link sm:block" aria-hidden />
      <div className="min-w-0 grow basis-72">
        <h2 className="text-sm font-semibold">{t(prompt.title)}</h2>
        <p className="mt-1 text-[13px] text-muted-foreground">{t(prompt.description)}</p>
      </div>
      <Link
        href={`/support?source=${source}`}
        className="inline-flex min-h-11 min-w-0 items-center gap-2 text-sm font-medium text-link underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring sm:min-h-10"
      >
        {t(prompt.action)}
        <RiArrowRightLine className="size-4 shrink-0 rtl:rotate-180" aria-hidden />
      </Link>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        className="absolute top-1 end-1 text-muted-foreground sm:top-2 sm:end-2"
        aria-label={t("Dismiss enterprise support suggestion")}
        title={t("Dismiss enterprise support suggestion")}
        onClick={() => setDismissed(true)}
      >
        <RiCloseLine aria-hidden />
      </Button>
    </aside>
  )
}
