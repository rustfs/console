import type { NavItem } from "@/types/app-config"
import { getVisibleNavigation, groupNavigation, isExternalNav } from "./sidebar-navigation"
import { getBucketNavigationItems } from "./bucket-navigation"

export interface QuickLink {
  label: string
  href: string
  section: string
  icon?: string
  keywords?: string[]
}

export function pageLinks(navs: NavItem[], allowed: (path: string) => boolean): QuickLink[] {
  const groups = groupNavigation(getVisibleNavigation(navs, allowed))
  const pages = new Map<string, QuickLink>()
  for (const group of groups) {
    for (const item of group.items) {
      if (item.to && !isExternalNav(item)) {
        pages.set(item.to, { label: item.label, href: item.to, section: group.label, icon: item.icon })
      }
      for (const child of item.children ?? []) {
        if (child.to && !isExternalNav(child)) {
          pages.set(child.to, { label: child.label, href: child.to, section: item.label, icon: child.icon })
        }
      }
    }
  }
  for (const [href, label] of [
    ["/buckets", "Bucket Settings"],
    ["/events", "Events"],
    ["/lifecycle", "Lifecycle"],
  ]) {
    if (allowed(href)) pages.set(href, { href, label, section: "S3 Buckets", icon: "ri:box-3-line" })
  }
  return [...pages.values()]
}

export function bucketDestination(bucket: string, allowed: (path: string) => boolean, current?: string) {
  const items = getBucketNavigationItems(bucket, allowed)
  return (items.find(({ route }) => route === current) ?? items[0])?.href
}

export function matchQuickLinks(links: QuickLink[], query: string, translate: (label: string) => string) {
  const words = query.trim().toLowerCase().split(/\s+/)
  return links.filter(({ label, section, href, keywords = [] }) => {
    const text = [translate(section), translate(label), section, label, href, ...keywords, ...keywords.map(translate)]
      .join(" ")
      .toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
