"use client"

import { TargetForm, type TargetFormProps } from "@/components/events-target/new-form"
import { useAuditTarget } from "@/hooks/use-audit-target"

export function AuditTargetNewForm(props: TargetFormProps) {
  const { updateAuditTarget } = useAuditTarget()
  return <TargetForm {...props} audit saveLegacy={updateAuditTarget} />
}
