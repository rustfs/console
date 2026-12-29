"use client"

import { createElement, useEffect, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiArrowRightLine, RiBox3Line, RiSearchLine, RiServerLine } from "@remixicon/react"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import navs from "@/config/navs"
import { useEnterpriseSupport } from "@/hooks/use-enterprise-support"
import { usePermissions } from "@/hooks/use-permissions"
import { useBucketPage } from "@/hooks/use-bucket-page"
import { BucketPages } from "@/components/buckets/pages"
import { useSystem } from "@/hooks/use-system"
import { normalizeSystemInfo } from "@/lib/performance-data"
import { bucketDestination, matchQuickLinks, pageLinks } from "@/lib/quick-navigation"
import { getIconComponent } from "@/lib/icon-map"

export function QuickNavigation() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"][data-open]')) return
      event.preventDefault()
      setOpen(true)
    }
    document.addEventListener("keydown", shortcut)
    return () => document.removeEventListener("keydown", shortcut)
  }, [])
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        aria-label={t("Search pages or resources")}
        aria-keyshortcuts="Meta+K Control+K"
        className="flex size-11 shrink-0 items-center justify-center gap-2 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-ring md:h-9 md:w-56 md:justify-start md:border md:bg-card md:px-3"
      >
        <RiSearchLine className="size-4 shrink-0" aria-hidden />
        <span className="hidden min-w-0 flex-1 truncate text-start text-xs md:block">
          {t("Search pages or resources")}
        </span>
        <kbd className="hidden border px-1.5 font-mono text-xs md:block">⌘ K</kbd>
      </DialogTrigger>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-xl">
        <DialogTitle className="sr-only">{t("Search pages or resources")}</DialogTitle>
        {open && <QuickResults close={() => setOpen(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function QuickResults({ close }: { close: () => void }) {
  const { t } = useTranslation()
  const router = useRouter()
  const pathname = usePathname()
  const { canAccessPath, canAction } = usePermissions()
  const showSupport = useEnterpriseSupport()
  const { getSystemInfo } = useSystem()
  const [query, setQuery] = useState("")
  const [revision, setRevision] = useState(0)
  const list = canAction("s3:ListAllMyBuckets")
  const info = canAction("admin:ServerInfo")
  const bucketPage = useBucketPage({ view: "BASIC", enabled: list, search: query, pageSize: 12, forceOnMount: true })
  const buckets = bucketPage.rows.map((row) => row.Name)
  const [nodes, setNodes] = useState<string[] | null>()

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    if (info) {
      getSystemInfo(controller.signal, { suppress403Redirect: true })
        .then((data) => {
          const servers = normalizeSystemInfo(data).servers
          if (!cancelled) setNodes(servers?.flatMap(({ endpoint }) => (endpoint ? [endpoint] : [])) ?? null)
        })
        .catch(() => {
          if (!cancelled) setNodes(null)
        })
    }
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [info, getSystemInfo, revision])

  const links = pageLinks(navs, canAccessPath)
  if (showSupport) {
    links.push({
      label: "Get Help",
      href: "/support",
      section: "Administration",
      keywords: ["Community Support", "Enterprise Support", "Slack Channel", "RustFS documentation"],
    })
  }
  const pages = matchQuickLinks(links, query, (key) => t(key))
  const match = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase())
  const openPage = (href: string) => {
    if (!canAccessPath(href)) return
    close()
    router.push(href)
  }
  const pending = bucketPage.pending || (info && nodes === undefined)
  const failed = !!bucketPage.error || (info && nodes === null)
  const activeRoute = pathname.replace(/\/$/, "")
  return (
    <Command label={t("Search pages or resources")} shouldFilter={false} loop>
      <CommandInput
        autoFocus
        value={query}
        onValueChange={setQuery}
        className="h-12! ps-1 pe-10 text-base sm:text-sm"
        placeholder={t("Search pages or resources")}
      />
      <CommandList className="max-h-[min(65dvh,28rem)] p-2">
        {!pending && !failed && <CommandEmpty>{t("No results found.")}</CommandEmpty>}
        <CommandGroup heading={t("Pages")}>
          {pages.map(({ label, href, section, icon }) => {
            const Icon = getIconComponent(icon) ?? RiArrowRightLine
            return (
              <CommandItem
                key={href}
                value={href}
                onSelect={() => openPage(href)}
                className="min-h-11 gap-3 md:min-h-9"
              >
                <span aria-hidden>{createElement(Icon, { className: "size-4 shrink-0" })}</span>
                <span className="min-w-0 flex-1 truncate">{t(label)}</span>
                <span className="max-w-[45%] truncate text-xs text-muted-foreground">{t(section)}</span>
              </CommandItem>
            )
          })}
        </CommandGroup>
        {list && (
          <CommandGroup heading={t("Buckets")}>
            {buckets
              .filter(match)
              .slice(0, 12)
              .map((bucket) => {
                const href = bucketDestination(bucket, canAccessPath, activeRoute)
                return (
                  href && (
                    <CommandItem
                      key={bucket}
                      value={href}
                      onSelect={() => openPage(href)}
                      className="min-h-11 gap-3 md:min-h-9"
                    >
                      <RiBox3Line aria-hidden />
                      <bdi className="truncate">{bucket}</bdi>
                    </CommandItem>
                  )
                )
              })}
          </CommandGroup>
        )}
        {info && nodes && (
          <CommandGroup heading={t("Nodes")}>
            {nodes
              .filter(match)
              .slice(0, 12)
              .map((node) => (
                <CommandItem
                  key={node}
                  value={node}
                  onSelect={() => openPage(`/status?${new URLSearchParams({ node })}`)}
                  className="min-h-11 gap-3 md:min-h-9"
                >
                  <RiServerLine aria-hidden />
                  <bdi className="truncate">{node}</bdi>
                </CommandItem>
              ))}
          </CommandGroup>
        )}
      </CommandList>
      {list && <BucketPages {...bucketPage} />}
      {pending && (
        <p className="border-t px-4 py-2 text-xs text-muted-foreground" role="status">
          {t("Loading…")}
        </p>
      )}
      {failed && (
        <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-sm" role="alert">
          <span>{t("Some resources could not be loaded.")}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (bucketPage.error) bucketPage.refresh()
              if (nodes === null) {
                setNodes(undefined)
                setRevision((n) => n + 1)
              }
            }}
          >
            {t("Retry")}
          </Button>
        </div>
      )}
    </Command>
  )
}
