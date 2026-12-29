"use client"

import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"

const plans = [
  ["Cost", "Free", "Custom quote"],
  ["Open source storage features", "All included", "All included"],
  ["Deployment and sizing", "Self-managed with documentation", "Design review with RustFS engineers"],
  ["Migration and expansion", "Self-managed", "Planning and hands-on assistance"],
  ["Incident support", "Community discussions and public issues", "Dedicated support team"],
  ["Health checks", "Self-monitoring", "Regular reviews and recommendations"],
]

export function PlanComparison() {
  const { t } = useTranslation()
  const columns = useMemo<ColumnDef<string[]>[]>(
    () =>
      ["Feature", "Community", "Enterprise support"].map((key, index) => ({
        id: key,
        header: () => t(key),
        meta: { width: index === 0 ? "30%" : "35%" },
        cell: ({ row }) => t(row.original[index]),
      })),
    [t],
  )
  const { table } = useDataTable({ data: plans, columns, disablePagination: true, getRowId: (row) => row[0] })
  return (
    <DataTable
      table={table}
      caption={t("Plan comparison")}
      tableClass="table-fixed text-sm max-sm:text-xs [&_th]:font-sans [&_th]:text-xs [&_th]:font-semibold [&_th]:tracking-normal [&_th]:normal-case [&_tr>*]:border-e [&_tr>*]:py-3 [&_tr>*]:whitespace-normal [&_tr>*]:wrap-anywhere max-sm:[&_tr>*]:px-2! [&_tr>*:last-child]:border-e-0 [&_tr>*:last-child]:bg-selection/40! [&_tr>*:last-child]:text-link"
    />
  )
}

const questions = [
  [
    "Do I need a subscription for production use?",
    "No. You can deploy and operate RustFS yourself under the Apache 2.0 license.",
  ],
  [
    "How is enterprise support priced?",
    "Request a quote with your expected capacity, project timeline and the services you need.",
  ],
  [
    "Can I ask about a single project?",
    "Yes. Select the relevant service and describe which steps you need help with.",
  ],
  [
    "How do I request a quote from an offline environment?",
    "Prepare an inquiry here, then copy the preview and email it from a connected device.",
  ],
  ["Already a customer?", "For support or renewal, use the contact in your agreement or email the RustFS team."],
]

export function SupportQuestions() {
  const { t } = useTranslation()
  return (
    <Accordion className="border bg-card">
      {questions.map(([question, answer]) => (
        <AccordionItem key={question}>
          <AccordionTrigger className="items-center px-4 py-4 text-sm sm:px-6">{t(question)}</AccordionTrigger>
          <AccordionContent className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground sm:px-6">
            {t(answer)}
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  )
}
