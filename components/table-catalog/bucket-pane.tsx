"use client"

import { useId, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { SearchInput } from "@/components/search-input"
import { cn } from "@/lib/utils"

export function CatalogLayout({ children }: { children: ReactNode }) {
  return <div className="grid min-h-[32rem] border bg-card lg:grid-cols-[15rem_minmax(0,1fr)]">{children}</div>
}

export function CatalogBucketPane({
  title,
  description,
  action,
  search,
  searchLabel,
  placeholder,
  onSearch,
  names,
  selected,
  onSelect,
  icon: Icon,
  badge,
  children,
  emptyContent,
}: {
  emptyContent?: ReactNode
  title: string
  description?: string
  action?: ReactNode
  search: string
  searchLabel?: string
  placeholder?: string
  onSearch: (value: string) => void
  names: string[]
  selected: string
  onSelect: (name: string) => void
  icon: React.ElementType
  badge?: (name: string) => ReactNode
  children?: ReactNode
}) {
  const id = useId()
  const { t } = useTranslation()
  return (
    <aside className="flex min-h-0 min-w-0 flex-col border-b lg:border-b-0 lg:border-e" aria-labelledby={id}>
      <div className="space-y-3 border-b p-4">
        <div className="flex flex-col items-start gap-3">
          <div className="min-w-0">
            <h2 id={id} className="text-sm font-semibold">
              {title}
            </h2>
            {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
          </div>
          {action}
        </div>
        {searchLabel && (
          <SearchInput
            value={search}
            onChange={onSearch}
            placeholder={placeholder ?? t("Search buckets")}
            aria-label={searchLabel}
            clearable
          />
        )}
      </div>
      <div className="max-h-64 min-h-0 flex-1 divide-y overflow-y-auto lg:max-h-none">
        {names.length ? (
          names.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === selected}
              onClick={() => onSelect(name)}
              className={cn(
                "flex min-h-12 w-full items-center gap-3 border-s-2 border-transparent px-4 py-3 text-start transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50",
                name === selected && "border-s-primary bg-selection text-link",
              )}
            >
              <Icon
                className={cn("size-4 shrink-0", name === selected ? "text-primary" : "text-muted-foreground")}
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={name}>
                {name}
              </span>
              {badge?.(name)}
            </button>
          ))
        ) : emptyContent === null ? null : (
          <p className="p-4 text-sm text-muted-foreground">{emptyContent ?? t("No matching buckets.")}</p>
        )}
        {children}
      </div>
    </aside>
  )
}
