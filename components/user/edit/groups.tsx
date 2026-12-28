"use client"

import { useEffect, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowDownSLine } from "@remixicon/react"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Field, FieldContent, FieldLabel } from "@/components/ui/field"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandList } from "@/components/ui/command"
import { MultiSelectCommandItem } from "@/components/user/multi-select-command-item"

interface OptionItem {
  label: string
  value: string
}

export interface UserSelectionPage {
  search: string
  onSearch: (value: string) => void
  pending: boolean
  page: number
  previous?: () => void
  next?: () => void
  error?: boolean
  refresh: () => void
}

export interface UserSelectionProps {
  page?: UserSelectionPage
  onOpen?: () => void
  showSelection?: boolean
  value: string[]
  options: OptionItem[]
  disabled?: boolean
  isDisabled?: (name: string) => boolean
  onChange: (value: string[]) => void
}

export function UserEditGroups(props: UserSelectionProps) {
  const { t } = useTranslation()
  return (
    <UserSelection {...props} label={t("Groups")} placeholder={t("Select Group")} searchLabel={t("Search Group")} />
  )
}

export function UserSelection({
  value,
  options,
  disabled = false,
  isDisabled,
  onChange,
  page,
  onOpen,
  showSelection = true,
  label,
  placeholder,
  searchLabel,
}: UserSelectionProps & { label: string; placeholder: string; searchLabel: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerId = useId()
  const selectionSummaryId = `${triggerId}-selection`
  const selectionSummary = value.length ? value.join(", ") : placeholder

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const toggleGroup = (group: string) => {
    if (disabled || isDisabled?.(group) || page?.pending || page?.error) return
    if (value.includes(group)) {
      onChange(value.filter((item) => item !== group))
      return
    }
    onChange([...value, group])
  }

  return (
    <Field>
      <FieldLabel htmlFor={triggerId}>{label}</FieldLabel>
      <FieldContent>
        <Popover
          open={open}
          onOpenChange={(nextOpen) => {
            if (disabled) return
            if (nextOpen) onOpen?.()
            setOpen(nextOpen)
          }}
        >
          <PopoverTrigger
            render={
              <Button
                id={triggerId}
                type="button"
                variant="outline"
                className="min-h-10 w-full min-w-0 justify-between gap-2"
                aria-haspopup="listbox"
                aria-expanded={open}
                aria-label={`${label}: ${selectionSummary}`}
                aria-describedby={selectionSummaryId}
                disabled={disabled}
              >
                <span id={selectionSummaryId} className="truncate">
                  {selectionSummary}
                </span>
                <RiArrowDownSLine className="size-4 text-muted-foreground" aria-hidden />
              </Button>
            }
          />
          <PopoverContent className="w-(--anchor-width) max-w-(--available-width) p-0" align="start">
            <Command shouldFilter={!page}>
              <CommandInput
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={page?.search}
                onValueChange={page?.onSearch}
              />
              <CommandList
                role="listbox"
                aria-label={label}
                aria-multiselectable="true"
                aria-busy={page?.pending}
                className="max-h-[min(18rem,calc(var(--available-height)-7rem))]"
              >
                {!page?.error && <CommandEmpty>{page?.pending ? t("Loading…") : t("No Data")}</CommandEmpty>}
                {!page?.pending && !page?.error && (
                  <CommandGroup>
                    {options.map((option) => (
                      <MultiSelectCommandItem
                        key={option.value}
                        value={option.label}
                        selected={value.includes(option.value)}
                        disabled={isDisabled?.(option.value)}
                        onSelect={() => toggleGroup(option.value)}
                      >
                        <span className="min-w-0 break-all">{option.label}</span>
                      </MultiSelectCommandItem>
                    ))}
                  </CommandGroup>
                )}
              </CommandList>
            </Command>
            {page?.error && (
              <div className="flex items-center justify-between gap-2 p-2" role="alert">
                <span className="text-sm text-destructive">{t("Failed to get data")}</span>
                <Button type="button" variant="outline" size="sm" onClick={page.refresh}>
                  {t("Refresh")}
                </Button>
              </div>
            )}
            {page && (page.previous || page.next) && (
              <div className="px-2">
                <CursorPagination {...page} />
              </div>
            )}
          </PopoverContent>
        </Popover>
        {showSelection && value.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {value.map((group) => (
              <Badge key={group} variant="secondary" className="h-auto max-w-full whitespace-normal">
                <span className="break-all">{group}</span>
              </Badge>
            ))}
          </div>
        )}
      </FieldContent>
    </Field>
  )
}
