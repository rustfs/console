"use client"

import { useTranslation } from "react-i18next"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

interface RepairEndpointFieldProps {
  id: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
  error?: string
}

export function RepairEndpointField({ id, value, onChange, disabled, error }: RepairEndpointFieldProps) {
  const { t } = useTranslation()
  return (
    <Field className="min-w-0 md:col-span-2">
      <FieldLabel htmlFor={id}>{t("Management endpoint (optional)")}</FieldLabel>
      <Input
        className="scroll-mt-12"
        id={id}
        name={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="https://admin.example.com:9001"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        inputMode="url"
        disabled={disabled}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? id + "-error" : id + "-hint"}
      />
      <FieldDescription id={id + "-hint"}>
        {t("Only for remote replica repair. Leave blank for S3 replication alone.")}
      </FieldDescription>
      <FieldError id={id + "-error"}>{error}</FieldError>
    </Field>
  )
}
