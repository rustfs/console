"use client"

import type { ReactElement, ReactNode } from "react"
import { RiArrowRightSLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"

interface DetailProps {
  title: string
  description?: string
  children: ReactNode
}

export function PerformanceDetailContent({ title, description, children }: DetailProps) {
  return (
    <SheetContent className="max-h-dvh data-[side=right]:w-full data-[side=right]:sm:max-w-lg">
      <SheetHeader className="shrink-0 gap-1 border-b px-4 py-5 pe-14 [overflow-wrap:anywhere] sm:ps-6">
        <SheetTitle className="text-lg font-semibold">{title}</SheetTitle>
        {description ? <SheetDescription>{description}</SheetDescription> : null}
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 text-sm [overflow-wrap:anywhere] sm:px-6">
        {children}
      </div>
    </SheetContent>
  )
}

export function PerformanceDetailSheet({ trigger, ...details }: DetailProps & { trigger: ReactElement }) {
  return (
    <Sheet>
      <SheetTrigger render={trigger} />
      <PerformanceDetailContent {...details} />
    </Sheet>
  )
}

export function PerformanceDetailRow({
  icon,
  label,
  summary,
  ...details
}: DetailProps & { icon: ReactNode; label: string; summary: ReactNode }) {
  return (
    <div className="min-w-0">
      <PerformanceDetailSheet
        {...details}
        trigger={
          <Button
            type="button"
            variant="ghost"
            className="h-auto w-full justify-between gap-3 px-4 py-4 text-start whitespace-normal [overflow-wrap:anywhere] sm:px-5"
          >
            <span className="flex min-w-0 items-center gap-2 text-sm">
              {icon}
              {label}
            </span>
            <span className="flex min-w-0 items-center gap-2 text-end text-xs font-normal text-muted-foreground">
              {summary}
              <RiArrowRightSLine className="rtl:rotate-180" aria-hidden />
            </span>
          </Button>
        }
      />
    </div>
  )
}
