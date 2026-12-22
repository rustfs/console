"use client"

import { useTranslation } from "react-i18next"
import { RiBookOpenLine, RiStackLine } from "@remixicon/react"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { TopNavBreadcrumb } from "@/components/top-nav-breadcrumb"
import { ThemeSwitcher } from "@/components/theme-switcher"
import { LanguageSwitcher } from "@/components/language-switcher"
import { LinksGithub } from "@/components/links/github"
import { LinksX } from "@/components/links/x"
import { ConsoleNotices } from "@/components/console-notices"
import { QuickNavigation } from "@/components/quick-navigation"
import { useApi } from "@/contexts/api-context"
import { footerNavs } from "@/config/navs"
import { withUtm } from "@/lib/utm"

export function AppTopNav() {
  const { t } = useTranslation()
  const api = useApi()
  const endpoint = new URL(api.resolveUrl("")).host
  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-1 border-b bg-background px-3 sm:h-15 sm:gap-3 sm:px-6 xl:px-9">
      <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-4">
        <SidebarTrigger className="-ms-1 shrink-0" />
        <div className="hidden max-w-56 min-w-0 items-center gap-2 border-s ps-4 text-sm xl:flex">
          <RiStackLine className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <bdi title={endpoint} className="truncate font-medium">
            {endpoint}
          </bdi>
          <span aria-hidden className="text-muted-foreground">
            /
          </span>
        </div>
        <TopNavBreadcrumb />
      </div>
      <div className="flex shrink-0 items-center sm:gap-1">
        <QuickNavigation />
        <LanguageSwitcher />
        <ThemeSwitcher />
        <Popover>
          <PopoverTrigger render={<Button variant="ghost" size="icon" aria-label={t("Documentation")} />}>
            <RiBookOpenLine aria-hidden />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-auto max-w-[calc(100vw-2rem)] gap-2 p-2">
            {footerNavs.map((link) => (
              <a
                key={link.label}
                href={withUtm(link.to!, "top-nav")}
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-11 items-center gap-2 px-3 text-sm hover:bg-accent"
              >
                <RiBookOpenLine className="size-4" aria-hidden />
                {t(link.label)}
              </a>
            ))}
            <div className="flex gap-1 border-t pt-1">
              <LinksGithub />
              <LinksX />
            </div>
          </PopoverContent>
        </Popover>
        <ConsoleNotices />
      </div>
    </header>
  )
}
